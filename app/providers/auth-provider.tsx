/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";
import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import supabase from "@/client";
import { User } from "@supabase/supabase-js";
import { Payload } from "../components/login/SignupForm";
import { useRouter } from "next/navigation";
import { notify, messages } from "@/lib/notifications";
import { countPending } from "@/lib/outbox/client";
import { clearReplica } from "@/lib/offline/replica";

interface LoginPayload {
  email: string;
  password: string;
}

interface AuthContextProps {
  user: User | null;
  loading: boolean;
  signInWithGoogle: () => void;
  signOut: () => void;
  signUpNewUser: (payload: Payload) => void;
  signInWithEmail: (payload: LoginPayload) => void;
  profile: any;
  isSuper: boolean;
  resetPassword: (email: string) => Promise<void>;
  updateAppPassword: (password: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextProps>({
  user: null as unknown as User,
  loading: true,
  signInWithGoogle: () => {},
  signOut: () => {},
  signUpNewUser: () => {},
  signInWithEmail: () => {},

  profile: null,
  isSuper: false,
  resetPassword: async () => {},
  updateAppPassword: async () => {},
});

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<any>({});
  const [isSuper, setIsSuper] = useState(false);

  const router = useRouter();
  useEffect(() => {
    // const getInitialSession = async () => {
    //   const {
    //     data: { session },
    //   } = await supabase.auth.getSession();

    //   setUser(session?.user ?? null);
    //   setLoading(false);
    //   if (!session?.user) {
    //     router.push("/login");
    //   }
    // };

    // getInitialSession();

    const getUserWithRole = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user) {
        const { data: userProfile } = await supabase
          .from("users")
          .select("*")
          .eq("id", user.id)
          .single();

        setProfile({ ...user, profile: userProfile });
        setIsSuper(userProfile?.role === "super-admin");
      }
      return null;
    };

    getUserWithRole();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      setUser(session?.user ?? null);
      setLoading(false);
      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") {
        getUserWithRole();
      }
      if (event === "SIGNED_OUT") {
        setIsSuper(false);
        setProfile({});
        router.push("/login");
      }
    });

    return () => subscription?.unsubscribe();
  }, [router]);

  const signInWithGoogle = async () => {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `http://localhost:3000/auth/callback`,
        queryParams: {
          access_type: "offline",
          prompt: "consent",
        },
      },
    });

    if (error) {
    }
  };

  async function signUpNewUser(payload: Payload) {
    const { data: authData, error } = await supabase.auth.signUp({
      email: payload.email,
      password: payload.password,
      options: {
        data: {
          display_name: `${payload.firstName} ${payload.lastName}`,
        },
        emailRedirectTo: "http://localhost:3000/",
      },
    });

    if (error) {
      throw new Error("Error occured");
    }

    return authData;
  }

  async function signInWithEmail(payload: LoginPayload) {
    const { error } = await supabase.auth.signInWithPassword({
      email: payload.email,
      password: payload.password,
    });
    if (error) {
      throw new Error(error.message);
    }
  }

  const signOut = async () => {
    // Unsynced offline sales/payments only sync for the user who recorded
    // them, so signing out now would strand them on this device.
    if (user && "indexedDB" in window) {
      const pending = await countPending(user.id).catch(() => 0);
      if (pending > 0) {
        notify.warning(messages.offline.signOutBlocked(pending));
        return;
      }
    }
    const { error } = await supabase.auth.signOut();
    if (error) {
    }
    // The service worker caches the home page HTML, which contains this user's
    // data. Drop it so the next person on this device can't see it offline.
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith("pages-")).map((key) => caches.delete(key))
      );
    }
    // Same for the offline working-set copy (customers, debts, sales). The
    // outbox is empty at this point, so nothing unsynced is lost.
    if ("indexedDB" in window) {
      await clearReplica().catch(() => {});
    }
    // window.location.replace("http://localhost:3000/login");
  };

  const resetPassword = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/auth/callback?next=/reset-password`,
    });
    if (error) {
      throw error;
    }
  };

  const updateAppPassword = async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      throw error;
    }
  };

  const value = {
    user,
    loading,
    profile,
    signInWithGoogle,
    signOut,
    signUpNewUser,
    signInWithEmail,
    isSuper,
    resetPassword,
    updateAppPassword,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
